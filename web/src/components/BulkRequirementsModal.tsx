import { useMemo, useState } from 'react';

// Paste a block of requirements from a spreadsheet.
// Columns: Role · Task · FTE · Start Date · End Date · Note. With a header row the columns can be in any order
// (Task and Note are optional); without one they are read in that order — or, for a sheet made from the
// older template, as Role · FTE · Start · End.

export interface BulkReqRow { role: string; task: string; fte: string; start: string; end: string; note: string; }
interface ParsedRow extends BulkReqRow { rawRole: string; problem: string; }

const pad = (n: number) => String(n).padStart(2, '0');
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const yr = (y: number) => (y < 100 ? y + 2000 : y);
const real = (y: number, m: number, d: number) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };

// A date as Excel would paste it: 2026-08-01, 01/08/2026 (day first), 1-Aug-26, 1 Aug 2026, or a serial number.
function parseDate(raw: string): string | null {
  const s = (raw || '').trim().toLowerCase();
  if (!s) return null;
  const iso = (y: number, m: number, d: number) => (real(y, m, d) ? `${y}-${pad(m)}-${pad(d)}` : null);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (m) return iso(yr(+m[3]), +m[2], +m[1]);
  m = s.match(/^(\d{1,2})[\s\-/.]*([a-z]{3,9})[\s\-/.,]*(\d{2,4})$/);
  if (m) { const mi = MON.indexOf(m[2].slice(0, 3)); if (mi >= 0) return iso(yr(+m[3]), mi + 1, +m[1]); }
  if (/^\d{5}(\.0+)?$/.test(s)) {
    const n = Number(s);
    if (n > 30000 && n < 80000) { const t = new Date((n - 25569) * 86400000); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; }
  }
  return null;
}
// "1.5", "1,5" is not supported; "50%" = half a person
function parseFte(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const n = Number(s.replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n) || s.replace(/[^0-9.]/g, '') === '') return '';
  return String(s.includes('%') ? Math.round(n) / 100 : n);
}

const splitLine = (l: string) => (l.includes('\t') ? l.split('\t') : l.split(',')).map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
type Col = 'role' | 'task' | 'fte' | 'start' | 'end' | 'note';
const HEADERS: [Col, RegExp][] = [
  ['role', /^(position\s*\/?\s*role|position|role|discipline|resource\s*type)$/],
  ['task', /^(task|task\s*name|scope|activity|description)$/],
  ['fte', /^(ftes?|required\s*fte|qty|quantity|no\.?|number)$/],
  ['start', /^(start|start\s*date|from)$/],
  ['end', /^(end|end\s*date|finish|finish\s*date|to)$/],
  ['note', /^(notes?|comments?)$/],
];
/** the header row's column for each field, or null when the first line isn't a header */
function readHeader(cells: string[]): Partial<Record<Col, number>> | null {
  const map: Partial<Record<Col, number>> = {};
  cells.forEach((c, i) => { const k = c.toLowerCase().trim(); const hit = HEADERS.find(([col, re]) => re.test(k) && !(col in map)); if (hit) map[hit[0]] = i; });
  return 'fte' in map && 'start' in map && 'end' in map ? map : null;
}

function parse(text: string, hasHeader: boolean, roles: string[], roleMap: Record<string, string>): ParsedRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length);
  if (!lines.length) return [];
  const rows = lines.map(splitLine);
  const head = hasHeader ? readHeader(rows[0]) : null;
  const body = hasHeader ? rows.slice(1) : rows;
  const listed = new Map(roles.map((r) => [r.toLowerCase(), r]));
  return body.map((c) => {
    let col: Partial<Record<Col, number>>;
    if (head) col = head;
    // no header: the older 4-column sheet has the FTE second and a date third
    else if (parseFte(c[1] || '') !== '' && parseDate(c[2] || '')) col = { role: 0, fte: 1, start: 2, end: 3 };
    else col = { role: 0, task: 1, fte: 2, start: 3, end: 4, note: 5 };
    const get = (k: Col) => (col[k] === undefined ? '' : (c[col[k]!] || '').trim());
    const rawRole = get('role');
    const anyRole = !rawRole || /^\(?any( role)?\)?$/i.test(rawRole);
    // a role is matched to the managed list (any capitalisation); one that isn't there has to be mapped first
    const known = listed.get(rawRole.toLowerCase());
    const mapped = roleMap[rawRole.toLowerCase()];
    const role = anyRole ? '' : known ?? (mapped === '@any' ? '' : mapped ?? '');
    const fte = parseFte(get('fte')), start = parseDate(get('start')) || '', end = parseDate(get('end')) || '';
    const problem = !anyRole && !known && !mapped ? `"${rawRole}" isn't in the role list — choose what it should be, below`
      : !fte ? 'FTE is missing or not a number'
        : !start || !end ? 'A date is missing or not recognised'
          : end < start ? 'Finish is before the start' : '';
    return { rawRole, role, task: get('task'), fte, start, end, note: get('note'), problem };
  });
}

// header auto-detect: the first line names the FTE / start / end columns
const looksLikeHeader = (text: string) => !!readHeader(splitLine(text.split(/\r?\n/)[0] || ''));

interface Props {
  projectLabel: string;
  roles: string[];                                   // the managed role list, in order
  defaultFrom?: string; defaultTo?: string;          // the project's dates, used for the sample rows
  onClose: () => void;
  onSubmit: (rows: BulkReqRow[]) => Promise<void> | void;
}

export function BulkRequirementsModal({ projectLabel, roles, defaultFrom, defaultTo, onClose, onSubmit }: Props) {
  const [text, setText] = useState('');
  const [header, setHeader] = useState(false);
  const [busy, setBusy] = useState(false);
  const [roleMap, setRoleMap] = useState<Record<string, string>>({}); // pasted name (lower-case) → listed role, or '@any'

  const onPasteOrChange = (v: string) => { setText(v); setHeader(looksLikeHeader(v)); };
  const parsed = useMemo(() => parse(text, header, roles, roleMap), [text, header, roles, roleMap]);
  const valid = parsed.filter((r) => !r.problem);
  // pasted role names that aren't in the list (each asked about once)
  const unknown = useMemo(() => {
    const listed = new Set(roles.map((r) => r.toLowerCase()));
    return [...new Set(parsed.map((r) => r.rawRole).filter((n) => n && !/^\(?any( role)?\)?$/i.test(n) && !listed.has(n.toLowerCase())))];
  }, [parsed, roles]);

  async function submit() {
    setBusy(true);
    try {
      await onSubmit(valid.map((r) => ({ role: r.role, task: r.task, fte: r.fte, start: r.start, end: r.end, note: r.note })));
      onClose();
    } finally { setBusy(false); }
  }

  // The sample: the header row, a few example rows using real role names and this project's dates. Opens in Excel.
  const dmy = (iso: string) => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };
  function downloadSample() {
    const today = new Date().toISOString().slice(0, 10);
    const from = dmy(defaultFrom || today), to = dmy(defaultTo || defaultFrom || today);
    const pick = (name: string, i: number) => roles.find((r) => r.toLowerCase() === name.toLowerCase()) ?? roles[i] ?? name;
    const rows = [
      ['Role', 'Task', 'FTE', 'Start Date', 'End Date', 'Note'],
      [pick('Senior Engineer', 0), 'Drawing reviews', '0.5', from, to, ''],
      [pick('Engineer', 1), 'Electrical facility design', '2', from, to, ''],
      [pick('Draftsperson', 2), 'Drafting', '1.5', from, to, 'Delete these example rows'],
      ['', 'Site support', '1', from, to, 'Blank role = any role'],
    ];
    const csv = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'requirements-template.csv'; a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" style={{ width: 860 }} onMouseDown={(e) => e.stopPropagation()}>
        <h2>Bulk upload requirements — {projectLabel}</h2>
        <div className="body">
          <div className="hint">
            Paste rows from a spreadsheet. Columns: <b>Role</b>, <b>Task</b>, <b>FTE</b>, <b>Start Date</b>, <b>End Date</b>, <b>Note</b> — with a header row they can be in any order, and Task and Note are optional.
            Tab- or comma-separated. Dates as <code>DD/MM/YYYY</code>, <code>1-Aug-26</code> or <code>YYYY-MM-DD</code>. FTE as a number (<code>1.5</code>) or a percentage (<code>50%</code>). Leave the role blank for “any role”.
          </div>
          <details className="bulk-roles">
            <summary>Roles you can use ({roles.length})</summary>
            <div className="muted">{roles.join(' · ')}</div>
          </details>
          <textarea
            rows={7}
            style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }}
            placeholder={'Role\tTask\tFTE\tStart Date\tEnd Date\tNote\nSenior Engineer\tDrawing reviews\t0.5\t01/08/2026\t30/09/2026\nEngineer\tElectrical facility design\t2\t01/08/2026\t15/10/2026'}
            value={text}
            onChange={(e) => onPasteOrChange(e.target.value)}
          />
          <label className="check" style={{ marginTop: 6 }}>
            <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} /> First row is a header
          </label>

          {unknown.length > 0 && (
            <div className="bulk-unknown">
              <b>{unknown.length === 1 ? 'This role isn’t' : 'These roles aren’t'} in the role list</b> — choose what {unknown.length === 1 ? 'it' : 'each'} should be:
              {unknown.map((n) => (
                <label key={n} className="bulk-map">
                  <span>{n}</span>
                  <span className="muted">→</span>
                  <select value={roleMap[n.toLowerCase()] ?? ''} onChange={(e) => setRoleMap((m) => ({ ...m, [n.toLowerCase()]: e.target.value }))}>
                    <option value="">Choose a role…</option>
                    <option value="@any">Any role</option>
                    {roles.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
              ))}
            </div>
          )}

          {parsed.length > 0 && (
            <div className="bulk-preview">
              <div className="hint" style={{ margin: '8px 0 4px' }}>
                Preview — <b>{valid.length}</b> of {parsed.length} row{parsed.length === 1 ? '' : 's'} ready{parsed.length !== valid.length ? `, ${parsed.length - valid.length} need fixing` : ''}.
              </div>
              <table className="rq-table" style={{ maxWidth: '100%' }}>
                <thead><tr><th>Role</th><th>Task</th><th style={{ width: 56 }}>FTE</th><th style={{ width: 96 }}>Start</th><th style={{ width: 96 }}>End</th><th>Note</th><th style={{ width: 30 }} /></tr></thead>
                <tbody>
                  {parsed.map((r, i) => (
                    <tr key={i} className={r.problem ? 'bulk-bad' : ''} title={r.problem || undefined}>
                      <td>{r.role || (r.problem && r.rawRole ? <span style={{ color: 'var(--over)' }}>{r.rawRole}</span> : <span className="muted">(any role)</span>)}</td>
                      <td>{r.task || <span className="muted">—</span>}</td>
                      <td>{r.fte || <span className="muted">?</span>}</td>
                      <td>{r.start || <span className="muted">?</span>}</td>
                      <td>{r.end || <span className="muted">?</span>}</td>
                      <td>{r.note}</td>
                      <td>{r.problem ? <span style={{ color: 'var(--over)' }} title={r.problem}>⚠</span> : '✓'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="foot">
          <button className="btn left" onClick={downloadSample} title="Download a CSV template to fill in and paste back">⤓ Sample spreadsheet</button>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !valid.length} onClick={submit}>Add {valid.length || ''} requirement{valid.length === 1 ? '' : 's'}</button>
        </div>
      </div>
    </div>
  );
}
