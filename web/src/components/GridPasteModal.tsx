import { useMemo, useState } from 'react';
import { Engineer, Role } from '../lib/api';
import { diffDays, parseISO, startOfWeek, todayISO } from '../lib/dates';

export interface GridPasteCell { engineer_id: number; week_start: string; percent: number; role: string | null; }

const pad = (n: number) => String(n).padStart(2, '0');
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON_LABEL = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtWk = (iso: string) => { const d = parseISO(iso); return `${pad(d.getUTCDate())}-${MON_LABEL[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)}`; };
const yr = (y: number) => (y < 100 ? y + 2000 : y);
const realDate = (y: number, m: number, d: number) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };

// A week-column heading as Excel would paste it: 02-Feb-26, 2 Feb 2026, 2-Feb (no year), 02/02/2026 (day first),
// 2026-02-02, an Excel serial number, optionally prefixed "W/C". Returns null when it isn't a date.
function parseHeadDate(raw: string): { y: number | null; m: number; d: number } | null {
  const s = (raw || '').trim().toLowerCase().replace(/^(w\/c|wc|wk|week(\s+(of|commencing|starting|beginning))?)[\s:.]*/, '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return { y: +m[1], m: +m[2], d: +m[3] };
  m = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (m) return { y: yr(+m[3]), m: +m[2], d: +m[1] };
  m = s.match(/^(\d{1,2})[\s\-/.]*([a-z]{3,9})(?:[\s\-/.,]*(\d{2,4}))?$/);
  if (m) { const mi = MON.indexOf(m[2].slice(0, 3)); if (mi >= 0) return { y: m[3] ? yr(+m[3]) : null, m: mi + 1, d: +m[1] }; }
  if (/^\d{5}(\.0+)?$/.test(s)) {
    const n = Number(s);
    if (n > 30000 && n < 80000) { const t = new Date((n - 25569) * 86400000); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; }
  }
  return null;
}

const normName = (s: string) => (s || '').toLowerCase().replace(/\s+ext\.?$/, '').replace(/\s+/g, ' ').trim();
const splitLine = (l: string) => (l.includes('\t') ? l.split('\t') : l.split(',')).map((c) => c.trim());

interface WeekCol { col: number; week: string; snapped: boolean; }
interface PRow { name: string; eng: Engineer | null; role: string | null; values: (number | null | 'bad')[]; duplicate: boolean; }
interface Parsed { error: string | null; weekCols: WeekCol[]; rows: PRow[]; looksFractional: boolean; }

function parse(text: string, engineers: Engineer[], roles: Role[]): Parsed {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length);
  if (!lines.length) return { error: null, weekCols: [], rows: [], looksFractional: false };
  const head = splitLine(lines[0]);

  // week columns: every heading (after the first column) that reads as a date
  const dated: { col: number; y: number | null; m: number; d: number }[] = [];
  for (let c = 1; c < head.length; c++) { const p = parseHeadDate(head[c]); if (p && p.m >= 1 && p.m <= 12) dated.push({ col: c, ...p }); }
  if (!dated.length) return { error: 'The first row needs to be the heading row, with a week date over each column (e.g. 02-Feb-26).', weekCols: [], rows: [], looksFractional: false };

  // headings without a year (Excel shows "2-Feb"): start from the year that puts the first one nearest today, roll over at New Year
  let curYear: number | null = null, prev: { m: number; d: number } | null = null;
  const weekCols: WeekCol[] = [];
  for (const h of dated) {
    let y = h.y;
    if (y == null) {
      if (curYear == null) {
        const ty = Number(todayISO().slice(0, 4));
        curYear = [ty - 1, ty, ty + 1].filter((c) => realDate(c, h.m, h.d))
          .sort((a, b) => Math.abs(diffDays(todayISO(), `${a}-${pad(h.m)}-${pad(h.d)}`)) - Math.abs(diffDays(todayISO(), `${b}-${pad(h.m)}-${pad(h.d)}`)))[0] ?? ty;
      } else if (prev && (h.m < prev.m || (h.m === prev.m && h.d < prev.d))) curYear++;
      y = curYear;
    } else curYear = y;
    prev = { m: h.m, d: h.d };
    if (!realDate(y, h.m, h.d)) continue;
    const iso = `${y}-${pad(h.m)}-${pad(h.d)}`;
    const week = startOfWeek(iso);
    weekCols.push({ col: h.col, week, snapped: week !== iso });
  }
  if (!weekCols.length) return { error: 'None of the heading dates could be read.', weekCols: [], rows: [], looksFractional: false };

  // an optional role column sits between the name and the first week
  const roleCol = weekCols[0].col > 1 ? 1 : -1;
  const roleByLower = new Map(roles.map((r) => [r.name.toLowerCase(), r.name]));

  const byName = new Map<string, Engineer>();
  for (const e of [...engineers].sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0))) {
    if (!byName.has(normName(e.name))) byName.set(normName(e.name), e);
    if (e.email && !byName.has(e.email.toLowerCase())) byName.set(e.email.toLowerCase(), e);
  }

  let sawPercentSign = false, max = 0, numeric = 0;
  const seen = new Set<number>();
  const rows: PRow[] = [];
  for (const line of lines.slice(1)) {
    const c = splitLine(line);
    const name = (c[0] || '').trim();
    const values = weekCols.map((w) => {
      const raw = (c[w.col] || '').trim();
      if (!raw || raw === '-') return null;
      if (raw.includes('%')) sawPercentSign = true;
      const n = Number(raw.replace('%', '').replace(/,/g, '').trim());
      if (!Number.isFinite(n) || n < 0) return 'bad' as const;
      numeric++; if (n > max) max = n;
      return n;
    });
    if (!name && values.every((v) => v === null)) continue; // spacer row
    const eng = byName.get(normName(name)) ?? null;
    const roleRaw = roleCol >= 0 ? (c[roleCol] || '').trim() : '';
    const role = roleRaw ? (roleByLower.get(roleRaw.toLowerCase()) ?? roleRaw) : null;
    const duplicate = !!eng && seen.has(eng.id);
    if (eng) seen.add(eng.id);
    rows.push({ name, eng, role, values, duplicate });
  }
  return { error: null, weekCols, rows, looksFractional: numeric > 0 && !sawPercentSign && max <= 2 };
}

interface Props {
  projectLabel: string;
  engineers: Engineer[];
  roles: Role[];
  defaultRole: (engineerId: number) => string | null; // role to save when the pasted row has none
  template: string[][];                                // the current grid (or an example), for the sample download
  templateName: string;
  onClose: () => void;
  onApply: (cells: GridPasteCell[], engineerIds: number[]) => Promise<void>;
}

// Import a block copied from a spreadsheet laid out like the allocation grid:
// a heading row of week dates, then one row per resource (name, optional role, a % per week).
export function GridPasteModal({ projectLabel, engineers, roles, defaultRole, template, templateName, onClose, onApply }: Props) {
  const [text, setText] = useState('');
  const [fractionsOverride, setFractionsOverride] = useState<boolean | null>(null);
  const [blankClears, setBlankClears] = useState(false);
  const [busy, setBusy] = useState(false);

  const parsed = useMemo(() => parse(text, engineers, roles), [text, engineers, roles]);
  const fractions = fractionsOverride ?? parsed.looksFractional;
  const toPct = (n: number) => Math.max(0, Math.min(500, Math.round(fractions ? n * 100 : n)));

  const matched = parsed.rows.filter((r) => r.eng);
  const unmatched = parsed.rows.length - matched.length;
  const cells = useMemo(() => {
    const out: GridPasteCell[] = [];
    for (const r of parsed.rows) {
      if (!r.eng) continue;
      const role = r.role ?? defaultRole(r.eng.id);
      r.values.forEach((v, i) => {
        if (v === 'bad') return;
        if (v === null) { if (blankClears) out.push({ engineer_id: r.eng!.id, week_start: parsed.weekCols[i].week, percent: 0, role: null }); return; }
        out.push({ engineer_id: r.eng!.id, week_start: parsed.weekCols[i].week, percent: toPct(v), role });
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed, fractions, blankClears]);
  const badCells = parsed.rows.reduce((s, r) => s + (r.eng ? r.values.filter((v) => v === 'bad').length : 0), 0);
  const snapped = parsed.weekCols.filter((w) => w.snapped).length;
  const weeksSorted = parsed.weekCols.map((w) => w.week).sort();

  async function submit() {
    setBusy(true);
    try { await onApply(cells, matched.map((r) => r.eng!.id)); onClose(); }
    catch { /* the grid reports the error; keep the dialog open so nothing pasted is lost */ }
    finally { setBusy(false); }
  }

  function downloadSample() {
    const csv = template.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = templateName; a.click();
    URL.revokeObjectURL(url);
  }

  const rowSummary = (r: PRow) => {
    const nums = r.values.filter((v): v is number => typeof v === 'number');
    const filled = r.values.map((v, i) => (typeof v === 'number' ? parsed.weekCols[i].week : null)).filter((w): w is string => !!w).sort();
    return { count: nums.length, peak: nums.length ? Math.max(...nums.map(toPct)) : 0, from: filled[0], to: filled[filled.length - 1] };
  };

  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" style={{ width: 800 }} onMouseDown={(e) => e.stopPropagation()}>
        <h2>Paste from spreadsheet — {projectLabel}</h2>
        <div className="body">
          <div className="hint">
            Copy a block from a spreadsheet laid out like this grid and paste it below: a <b>heading row</b> with a week date over each column,
            then one row per resource — <b>name</b>, an optional <b>role</b> column, and a <b>%</b> for each week. Names must match a resource (or their email).
            Week dates can be any day of the week (they're placed in that Monday's week).
          </div>
          <textarea
            rows={7}
            style={{ width: '100%', fontFamily: 'monospace', fontSize: 12, whiteSpace: 'pre', overflowWrap: 'normal', overflowX: 'auto' }}
            placeholder={'Resource\tRole / discipline\t02-Feb-26\t09-Feb-26\t16-Feb-26\nJane Citizen\tSenior Engineer\t100\t100\t50\nJohn Smith\tDraftsperson\t40\t\t40'}
            value={text}
            onChange={(e) => { setText(e.target.value); setFractionsOverride(null); }}
          />
          <div className="row-inline">
            <label className="check" title="Tick if the sheet holds 0.5 for 50%, untick if it holds 50">
              <input type="checkbox" checked={fractions} onChange={(e) => setFractionsOverride(e.target.checked)} /> Values are fractions (0.5 = 50%)
            </label>
            <label className="check" title="Off: blank cells leave whatever is already allocated that week. On: blank cells remove it.">
              <input type="checkbox" checked={blankClears} onChange={(e) => setBlankClears(e.target.checked)} /> Blank cells clear existing allocations
            </label>
          </div>

          {parsed.error && text.trim() && <div className="gp-error">{parsed.error}</div>}

          {!parsed.error && parsed.rows.length > 0 && (
            <div className="bulk-preview">
              <div className="hint" style={{ margin: '8px 0 4px' }}>
                Preview — <b>{matched.length}</b> of {parsed.rows.length} row{parsed.rows.length === 1 ? '' : 's'} matched a resource
                {unmatched ? <>, <b style={{ color: 'var(--over)' }}>{unmatched} not matched</b> (skipped)</> : null}
                {' · '}{parsed.weekCols.length} week{parsed.weekCols.length === 1 ? '' : 's'} ({fmtWk(weeksSorted[0])} → {fmtWk(weeksSorted[weeksSorted.length - 1])})
                {snapped ? ` · ${snapped} heading date${snapped === 1 ? '' : 's'} moved to that week's Monday` : ''}
                {badCells ? ` · ${badCells} cell${badCells === 1 ? '' : 's'} not a number (skipped)` : ''}
              </div>
              <table className="rq-table" style={{ maxWidth: '100%' }}>
                <thead><tr><th>Resource</th><th>Role saved</th><th style={{ width: 70 }}>Weeks</th><th style={{ width: 170 }}>From → to</th><th style={{ width: 60 }}>Peak</th><th style={{ width: 30 }} /></tr></thead>
                <tbody>
                  {parsed.rows.map((r, i) => {
                    const s = rowSummary(r);
                    const role = r.eng ? (r.role ?? defaultRole(r.eng.id)) : r.role;
                    return (
                      <tr key={i} className={r.eng ? '' : 'bulk-bad'}>
                        <td>{r.eng ? r.eng.name : <>{r.name || <span className="muted">(blank)</span>} <span className="muted">— no resource with this name</span></>}</td>
                        <td>{role || <span className="muted">—</span>}</td>
                        <td>{s.count || <span className="muted">0</span>}</td>
                        <td>{s.count ? `${fmtWk(s.from!)} → ${fmtWk(s.to!)}` : <span className="muted">—</span>}</td>
                        <td>{s.count ? `${s.peak}%` : <span className="muted">—</span>}</td>
                        <td>{!r.eng ? <span style={{ color: 'var(--over)' }} title="No resource with this name — add them in Manage, or fix the name">⚠</span>
                          : r.duplicate ? <span style={{ color: '#b5762a' }} title="This resource appears more than once — where both rows have a value for a week, the lower row wins">⚠</span> : '✓'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="foot">
          <button className="btn left" onClick={downloadSample} title="Download this project's grid as a spreadsheet to edit and paste back">⤓ Sample spreadsheet</button>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || (!cells.length && !matched.length)} onClick={submit}>
            {cells.length ? `Import ${cells.length} cell${cells.length === 1 ? '' : 's'}` : matched.length ? `Add ${matched.length} row${matched.length === 1 ? '' : 's'}` : 'Import'}
          </button>
        </div>
      </div>
    </div>
  );
}
