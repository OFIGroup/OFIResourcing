import { useMemo, useState } from 'react';

export interface ParsedReqRow { role: string; fte: string; start: string; end: string; valid: boolean; raw: string; }

const pad = (n: number) => String(n).padStart(2, '0');

// Accepts ISO (YYYY-MM-DD) or day-first DD/MM/YYYY (and -, . separators, 2-digit years).
function parseDate(s: string): string | null {
  s = (s || '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (m) { let y = +m[3]; if (y < 100) y += 2000; return `${y}-${pad(+m[2])}-${pad(+m[1])}`; }
  return null;
}

function parse(text: string, hasHeader: boolean): ParsedReqRow[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim().length);
  const rows = lines.map((l) => (l.includes('\t') ? l.split('\t') : l.split(',')).map((c) => c.trim()));
  const body = hasHeader ? rows.slice(1) : rows;
  return body.map((c, i) => {
    const role = c[0] || '';
    const fteRaw = (c[1] || '').replace(/[^0-9.]/g, '');
    const start = parseDate(c[2] || '');
    const end = parseDate(c[3] || '');
    const fteOk = fteRaw !== '' && Number.isFinite(Number(fteRaw));
    return { role, fte: fteRaw, start: start || '', end: end || '', valid: !!(start && end && fteOk), raw: lines[hasHeader ? i + 1 : i] };
  });
}

// auto-detect a header row: first row's FTE/date cells don't parse
function looksLikeHeader(text: string): boolean {
  const first = (text.split(/\r?\n/)[0] || '');
  const c = (first.includes('\t') ? first.split('\t') : first.split(',')).map((x) => x.trim());
  if (!c.length) return false;
  const fteOk = c[1] && Number.isFinite(Number(c[1].replace(/[^0-9.]/g, ''))) && c[1].replace(/[^0-9.]/g, '') !== '';
  const dateOk = !!parseDate(c[2] || '');
  return !(fteOk || dateOk);
}

interface Props {
  projectLabel: string;
  onClose: () => void;
  onSubmit: (rows: { role: string; fte: string; start: string; end: string }[]) => Promise<void> | void;
}

export function BulkRequirementsModal({ projectLabel, onClose, onSubmit }: Props) {
  const [text, setText] = useState('');
  const [header, setHeader] = useState(false);
  const [busy, setBusy] = useState(false);

  const onPasteOrChange = (v: string) => { setText(v); setHeader(looksLikeHeader(v)); };
  const parsed = useMemo(() => parse(text, header), [text, header]);
  const valid = parsed.filter((r) => r.valid);

  async function submit() {
    setBusy(true);
    try {
      await onSubmit(valid.map((r) => ({ role: r.role, fte: r.fte, start: r.start, end: r.end })));
      onClose();
    } finally { setBusy(false); }
  }

  // download a CSV template (opens in Excel) with the expected columns + example rows to populate
  function downloadSample() {
    const rows = [
      ['Position/Role', 'FTEs', 'Start Date', 'End Date'],
      ['Senior Engineer', '2', '01/08/2026', '30/09/2026'],
      ['Drafter', '1.5', '01/08/2026', '15/10/2026'],
      ['', '1', '01/08/2026', '15/10/2026'],
    ];
    const csv = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'requirements-template.csv'; a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" style={{ width: 720 }} onMouseDown={(e) => e.stopPropagation()}>
        <h2>Bulk upload requirements — {projectLabel}</h2>
        <div className="body">
          <div className="hint">
            Paste rows from a spreadsheet. Four columns in order: <b>Position/Role</b>, <b>FTEs</b>, <b>Start Date</b>, <b>End Date</b>.
            Tab- or comma-separated. Dates as <code>DD/MM/YYYY</code> or <code>YYYY-MM-DD</code>. Leave the role blank for "any role".
          </div>
          <textarea
            rows={7}
            style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }}
            placeholder={'Senior Engineer\t2\t01/08/2026\t30/09/2026\nDrafter\t1.5\t01/08/2026\t15/10/2026'}
            value={text}
            onChange={(e) => onPasteOrChange(e.target.value)}
          />
          <label className="check" style={{ marginTop: 6 }}>
            <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} /> First row is a header
          </label>

          {parsed.length > 0 && (
            <div className="bulk-preview">
              <div className="hint" style={{ margin: '8px 0 4px' }}>
                Preview — <b>{valid.length}</b> of {parsed.length} row{parsed.length === 1 ? '' : 's'} ready{parsed.length !== valid.length ? `, ${parsed.length - valid.length} need fixing` : ''}.
              </div>
              <table className="rq-table" style={{ maxWidth: '100%' }}>
                <thead><tr><th>Position / Role</th><th style={{ width: 70 }}>FTEs</th><th style={{ width: 110 }}>Start</th><th style={{ width: 110 }}>End</th><th style={{ width: 30 }} /></tr></thead>
                <tbody>
                  {parsed.map((r, i) => (
                    <tr key={i} className={r.valid ? '' : 'bulk-bad'}>
                      <td>{r.role || <span className="muted">(any role)</span>}</td>
                      <td>{r.fte || <span className="muted">—</span>}</td>
                      <td>{r.start || <span className="muted">?</span>}</td>
                      <td>{r.end || <span className="muted">?</span>}</td>
                      <td>{r.valid ? '✓' : <span style={{ color: 'var(--over)' }} title="Needs FTE + both dates">⚠</span>}</td>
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
