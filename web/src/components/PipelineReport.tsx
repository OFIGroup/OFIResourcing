import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Allocation, api, isProspect, Project, projectWeight, Requirement, RoleLine } from '../lib/api';
import { addDays, diffDays, fmtFull, fmtMonth, parseISO, todayISO } from '../lib/dates';
import { textWidth } from '../lib/measure';

// measured in bold so the estimate errs wide (keeps a right-edge label fully inside the chart)
const LABEL_FONT = 'bold 10px "Helvetica Neue", Helvetica, Arial, sans-serif';

// perceived brightness of a #rrggbb colour — pale bars get dark text
function isLight(hex: string): boolean {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec((hex || '').trim());
  if (!m) return false;
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16));
  return (0.299 * r + 0.587 * g + 0.114 * b) > 165;
}

const WIDE_FROM = '2024-01-01';
const WIDE_TO = '2035-12-31';
const pad2 = (n: number) => String(n).padStart(2, '0');

interface Mon { firstISO: string; label: string; year: number; days: number; firstOfYear: boolean; }

// Whole months spanning fromISO..toISO (both first-of-month aligned by the caller).
function monthList(fromISO: string, toISO: string): Mon[] {
  const out: Mon[] = [];
  let y = parseISO(fromISO).getUTCFullYear(), m = parseISO(fromISO).getUTCMonth();
  const endY = parseISO(toISO).getUTCFullYear(), endM = parseISO(toISO).getUTCMonth();
  for (let guard = 0; guard < 160; guard++) {
    const firstISO = `${y}-${pad2(m + 1)}-01`;
    const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    out.push({ firstISO, label: fmtMonth(firstISO), year: y, days, firstOfYear: m === 0 });
    if (y === endY && m === endM) break;
    m++; if (m > 11) { m = 0; y++; }
  }
  return out;
}

// A pipeline-of-work PDF: the portfolio Gantt from today onward (current + upcoming projects), with a
// one-line-plus brief for each underneath. Printable / save-as-PDF via the browser.
export function PipelineReport({ projects, onClose }: { projects: Project[]; onClose: () => void }) {
  const [reqs, setReqs] = useState<Requirement[]>([]);
  const [allocs, setAllocs] = useState<Allocation[]>([]);
  const [roleLines, setRoleLines] = useState<RoleLine[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    Promise.all([api.requirements(), api.allocations(WIDE_FROM, WIDE_TO), api.roleLines()])
      .then(([r, a, l]) => { setReqs(r); setAllocs(a); setRoleLines(l); })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  const model = useMemo(() => {
    const today = todayISO();
    // overhead-type categories are internal, not client-facing pipeline work — keep them off the PDF
    const isOverhead = (c: string | null) => (c || '').toUpperCase().includes('OVERHEAD');
    const activeById = new Map(projects.filter((p) => !p.archived && !isOverhead(p.category)).map((p) => [p.id, p]));

    // scheduled span (requirements + allocations) per active project
    const span = new Map<number, { from: string; to: string }>();
    const grow = (id: number, s: string, e: string) => {
      if (!activeById.has(id)) return;
      const cur = span.get(id);
      if (!cur) span.set(id, { from: s, to: e });
      else { if (s < cur.from) cur.from = s; if (e > cur.to) cur.to = e; }
    };
    for (const r of reqs) if (r.start_date && r.end_date) grow(r.project_id, r.start_date, r.end_date);
    for (const a of allocs) if (a.start_date && a.end_date) grow(a.project_id, a.start_date, a.end_date);
    // open (unfilled) role hours planned on the allocation grid also put a project on the pipeline
    for (const l of roleLines) if (l.engineer_id == null) for (const [wk, pct] of Object.entries(l.weeks)) if (pct > 0) grow(l.project_id, wk, addDays(wk, 4));

    // pipeline = active projects whose work runs on/after today, earliest-starting first
    const rows = [...span.entries()]
      .filter(([, s]) => s.to >= today)
      .map(([id, s]) => { const p = activeById.get(id)!; return { id, job_number: p.job_number, name: p.name, pm: p.pm, status: p.status, color: p.color || '#4e79a7', brief: p.brief || '', from: s.from, to: s.to, conf: isProspect(p.category) ? Math.round(projectWeight(p) * 100) : null }; })
      .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : (a.job_number || '~').localeCompare(b.job_number || '~')));

    if (!rows.length) return null;

    // axis: first of the current month → end of the month of the last project
    const axisStart = `${today.slice(0, 7)}-01`;
    let lastTo = rows[0].to;
    for (const r of rows) if (r.to > lastTo) lastTo = r.to;
    const ly = parseISO(lastTo).getUTCFullYear(), lm = parseISO(lastTo).getUTCMonth();
    const axisEnd = `${ly}-${pad2(lm + 1)}-${pad2(new Date(Date.UTC(ly, lm + 1, 0)).getUTCDate())}`;
    const months = monthList(axisStart, axisEnd);
    const total = diffDays(axisStart, axisEnd) + 1;

    return { rows, months, axisStart, axisEnd, total, today };
  }, [projects, reqs, allocs, roleLines]);

  const pctOf = (fromISO: string, d: string, total: number) => (diffDays(fromISO, d) / total) * 100;

  return createPortal(
    <div className="print-view">
      <div className="print-actions">
        <button className="btn primary" onClick={() => window.print()}>Print / Save as PDF</button>
        <button className="btn" onClick={onClose}>Close</button>
      </div>

      <div className="print-doc pipeline-report">
        <div className="print-head">
          <img src="/ofi-logo.png" alt="OFI" />
          <div>
            <h1>Work Pipeline</h1>
            <div className="print-range">{model ? `${model.rows.length} current & upcoming project${model.rows.length === 1 ? '' : 's'}` : 'Current & upcoming projects'} · from {fmtFull(todayISO())} onward</div>
          </div>
        </div>

        {!loaded ? (
          <div className="muted" style={{ padding: 16 }}>Loading…</div>
        ) : !model ? (
          <div className="muted" style={{ padding: 16 }}>No current or upcoming scheduled work on any active project.</div>
        ) : (
          <>
            <div className="pl-gantt">
              <div className="pl-lines">
                {model.months.map((m, i) => i === 0 ? null : (
                  <span key={m.firstISO} className={`pl-line${m.firstOfYear ? ' yr' : ''}`} style={{ left: `${pctOf(model.axisStart, m.firstISO, model.total)}%` }} />
                ))}
                {model.today > model.axisStart && <span className="pl-today" style={{ left: `${pctOf(model.axisStart, model.today, model.total)}%` }} />}
              </div>

              <div className="pl-row pl-head-row">
                <div className="pl-track">
                  {model.months.map((m) => (
                    <span key={m.firstISO} className={`pl-mlabel${m.firstOfYear ? ' yr' : ''}`}
                      style={{ left: `${pctOf(model.axisStart, m.firstISO, model.total)}%`, width: `${(m.days / model.total) * 100}%` }}>
                      {m.label}{m.firstOfYear ? <span className="pl-yr">{m.year}</span> : null}
                    </span>
                  ))}
                </div>
              </div>

              {model.rows.map((r) => {
                const barFrom = r.from < model.axisStart ? model.axisStart : r.from;
                const left = pctOf(model.axisStart, barFrom, model.total);
                const right = Math.max(left + 0.6, pctOf(model.axisStart, addDays(r.to, 1), model.total));
                // The name sits on the bar: white where it overlaps the bar, dark where it runs past the end.
                // It starts at the bar's start, pulled left only as far as needed to stay inside the chart.
                const confNote = r.conf != null ? ` · ${r.conf}% confidence` : ''; // future prospects only
                const text = `${r.job_number ? r.job_number + ' · ' : ''}${r.name}${confNote}`;
                const labelLeft = `max(0px, min(${left}%, calc(100% - ${Math.ceil(textWidth(text, LABEL_FONT)) + 16}px)))`;
                const label = <>{r.job_number ? <><b>{r.job_number}</b> · </> : null}{r.name}{confNote}</>;
                const paleBar = isLight(r.color); // white text is unreadable on a pale bar — keep the name dark throughout
                return (
                  <div className="pl-row" key={r.id}>
                    <div className="pl-track" title={`${text}\n${fmtFull(r.from)} → ${fmtFull(r.to)}`}>
                      <span className={`pl-label dark${paleBar ? ' over' : ''}`} style={{ left: labelLeft }}>{label}</span>
                      <div className="pl-bar" style={{ left: `${left}%`, width: `${right - left}%`, background: r.color }} />
                      {!paleBar && (
                        <div className="pl-wlayer" style={{ clipPath: `inset(0 ${100 - right}% 0 ${left}%)` }}>
                          <span className="pl-label" style={{ left: labelLeft }}>{label}</span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <h2 className="pl-briefs-h">Project briefs</h2>
            <div className="pl-briefs">
              {model.rows.map((r) => (
                <div className="pl-brief" key={r.id}>
                  <div className="pl-brief-head">
                    <span className="pl-swatch" style={{ background: r.color }} />
                    <span className="pl-brief-title">{r.job_number ? <b>{r.job_number} · </b> : null}{r.name}</span>
                    <span className="pl-brief-meta">
                      {fmtFull(r.from)} – {fmtFull(r.to)}{r.pm ? ` · PM ${r.pm}` : ''}{r.status ? ` · ${r.status}` : ''}{r.conf != null ? ` · Future prospect, ${r.conf}% confidence` : ''}
                    </span>
                  </div>
                  <div className={`pl-brief-body${r.brief ? '' : ' muted'}`}>
                    {r.brief || 'No brief yet — add one from the project edit menu.'}
                  </div>
                </div>
              ))}
            </div>

            <div className="print-legend">
              <span>Bars show each project's scheduled span (requirements + allocations) from today onward.</span>
              <span className="gen">Generated {fmtFull(todayISO())}</span>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}
